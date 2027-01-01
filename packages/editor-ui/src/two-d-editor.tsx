import { translate, useText } from './i18n';
// 编辑器的 2D 模式（docs/05 第 13 节）：正交 XY 视图（中键 / 右键拖动平移、滚轮按光标缩放）、XY 网格、网格吸附、
// Tilemap 工具（调色板、笔刷、矩形、油漆桶、橡皮、吸管、图层；规则图块自动拼接、多图块按权重的随机笔刷），一笔 = 一个事务（走 Core 的 tilemap.edit）、帧动画预览。
// 2D 项目（project.json dimension = "2d"）打开时自动进入；工具栏“2D / 3D”手动切换。模式状态在这里，不进全局 store。
import { useEffect } from 'react';
import { useToolbarMenu } from './toolbar-menu';
import { create } from 'zustand';
import * as THREE from 'three/webgpu';
import { applyTileEdits, cellRandom, defaultsOf, getComponentDef, getTwoDBackend, pickWeighted, TileGrid, type SpriteClip, type TileEditOp, type TileLayer, type TilesetDoc } from '@aige/core';
import { setPixelsPerUnit, spriteData, View2D } from '@aige/runtime';
import { openSpriteAnimEditor } from './sprite-anim-editor';
import * as A from './actions';
import type { Rpc } from './rpc';
import { addLocalLog, get as getEditor, toast, useStore } from './store';
import { assetUrl, type Viewport } from './viewport';

export type TileTool = 'none' | 'brush' | 'rect' | 'fill' | 'erase' | 'pick';
export type Snap2D = 'pixel' | 'tile' | 'off';
interface TwoDState {
  /** 当前是 2D 视图 */
  enabled: boolean;
  /** 项目是 2D 项目 */
  project2D: boolean;
  ppu: number;
  tool: TileTool;
  tile: number;
  layer: number;
  snap: Snap2D;
  animPreview: boolean;
  /** 正在编辑的 Tilemap 实体（选中的 Tilemap，没有选中时取场景里第一个） */
  target: string | null;
  tileset: { guid: string; doc: TilesetDoc } | null;
  /** 规则图块（自动拼接）：tileset.rules 里的规则名；选中时笔刷 / 矩形 / 橡皮按规则画 */
  rule: string | null;
  /** 随机笔刷：[[图块, 权重], ...]（调色板里 Ctrl+点击加入，Alt+点击移除）；为 null 时用单个图块 */
  random: [number, number][] | null;
}
export const useTwoD = create<TwoDState>(() => ({ enabled: false, project2D: false, ppu: 32, tool: 'none', tile: 0, layer: 0, snap: 'pixel', animPreview: true, target: null, tileset: null, rule: null, random: null }));
const st = () => useTwoD.getState();
const setSt = useTwoD.setState;
export const is2D = () => st().enabled;

let rpc: Rpc | null = null;
let editor: Editor2D | null = null;

/** main.tsx 里调用：拿 RPC，打开项目后查询维度 */
export function installTwoD(r: Rpc): void { rpc = r; }
export async function onProjectOpened(): Promise<void> {
  if (!rpc) return;
  try {
    const d = await rpc.call<{ dimension: '2d' | '3d'; pixelsPerUnit: number }>('project.dimension');
    setPixelsPerUnit(d.pixelsPerUnit);
    setSt({ project2D: d.dimension === '2d', ppu: d.pixelsPerUnit });
    if (d.dimension === '2d' && !st().enabled) editor?.setEnabled(true);
  } catch { /* 旧 Core 没有这个方法 */ }
}

export function attachTwoD(v: Viewport | null): void {
  editor?.dispose();
  editor = v ? new Editor2D(v) : null;
  if (editor && st().project2D) editor.setEnabled(true);
}
export const twoDEditor = () => editor;

const tilemapOf = (id: string | null) => (id ? getEditor().doc?.entities.find((e) => e.id === id && e.components.Tilemap) : undefined);
interface TmData { tileset: string | null; cellSize: [number, number]; layers: TileLayer[] }
const tmData = (raw: unknown) => ({ ...(defaultsOf(getComponentDef('Tilemap')!) as object), ...(raw as object) }) as TmData;

export class Editor2D {
  readonly camera = new THREE.OrthographicCamera(-10, 10, 6, -6, 0.1, 5000);
  readonly grid: THREE.GridHelper;
  /** 视野高度（米）和中心 */
  viewH = 14;
  center = new THREE.Vector2(0, 2);
  private aspect = 16 / 9;
  private drag: { id: number; x: number; y: number } | null = null;
  private paint: { id: number; ops: Map<string, number>; start: [number, number]; last: [number, number]; grid: TileGrid; base: TileGrid; tm: string; ts: TilesetDoc | null } | null = null;
  private hover = new THREE.LineLoop(new THREE.BufferGeometry().setFromPoints([new THREE.Vector3(0, 0, 0), new THREE.Vector3(1, 0, 0), new THREE.Vector3(1, 1, 0), new THREE.Vector3(0, 1, 0)]), new THREE.LineBasicMaterial({ color: '#ffd166', depthTest: false }));
  private selBoxes: THREE.Box3Helper[] = [];
  private unsub: (() => void)[] = [];
  private animT = 0;
  version = 0;

  constructor(readonly v: Viewport) {
    this.grid = new THREE.GridHelper(400, 400, 0x5a6270, 0x2f343d);
    this.grid.rotation.x = Math.PI / 2;
    this.grid.position.z = -50;
    this.grid.userData.editorOnly = true;
    const gm = this.grid.material as THREE.Material;
    gm.depthWrite = false; gm.transparent = true; gm.opacity = 0.35;
    this.grid.visible = false;
    v.view.scene.add(this.grid);
    this.hover.visible = false;
    this.hover.renderOrder = 9999;
    this.hover.userData.editorOnly = true;
    v.view.scene.add(this.hover);
    const c = v.canvas;
    c.addEventListener('pointerdown', this.onDown, true);
    c.addEventListener('pointermove', this.onMove, true);
    c.addEventListener('pointerup', this.onUp, true);
    c.addEventListener('wheel', this.onWheel, { capture: true, passive: false });
    this.unsub.push(useStore.subscribe((s, p) => { if (s.selection !== p.selection || s.doc !== p.doc) this.syncTarget(); }));
    this.unsub.push(useTwoD.subscribe((s, p) => { if (s.tool !== p.tool) { this.hover.visible = false; this.v.poke(); } }));
    this.syncTarget();
    this.apply();
  }

  dispose(): void {
    const c = this.v.canvas;
    c.removeEventListener('pointerdown', this.onDown, true);
    c.removeEventListener('pointermove', this.onMove, true);
    c.removeEventListener('pointerup', this.onUp, true);
    c.removeEventListener('wheel', this.onWheel, true);
    for (const u of this.unsub) u();
    this.grid.removeFromParent();
    this.hover.removeFromParent();
    for (const b of this.selBoxes) b.removeFromParent();
  }

  setEnabled(on: boolean): void {
    if (st().enabled === on) return;
    setSt({ enabled: on });
    this.v.cam.disabled = on;
    if (on) this.frameAll();
    this.v.twoDChanged();
    this.apply();
  }

  private apply(): void {
    const on = st().enabled;
    this.grid.visible = on && getEditor().viewSettings.grid && !getEditor().gameView;
    this.updateCamera();
    this.version++;
    this.v.poke();
  }

  resize(w: number, h: number): void { this.aspect = w / Math.max(1, h); this.updateCamera(); }

  updateCamera(): void {
    const h = this.viewH / 2, w = h * this.aspect;
    const c = this.camera;
    c.left = -w; c.right = w; c.top = h; c.bottom = -h;
    c.position.set(this.center.x, this.center.y, 1000);
    c.lookAt(this.center.x, this.center.y, 0);
    c.near = 0.1; c.far = 5000;
    c.updateProjectionMatrix();
    c.updateMatrixWorld();
    // 网格跟着视野移动（整数米对齐），看起来是无限网格
    this.grid.position.x = Math.round(this.center.x);
    this.grid.position.y = Math.round(this.center.y);
    this.version++;
  }

  /** 屏幕坐标 → 世界 XY（z=0 平面） */
  worldAt(clientX: number, clientY: number): THREE.Vector2 {
    const r = this.v.canvas.getBoundingClientRect();
    const nx = (clientX - r.left) / r.width, ny = (clientY - r.top) / r.height;
    return new THREE.Vector2(this.center.x + (nx - 0.5) * this.viewH * this.aspect, this.center.y - (ny - 0.5) * this.viewH);
  }

  frame(box: THREE.Box3): void {
    if (box.isEmpty()) return;
    const c = box.getCenter(new THREE.Vector3()), s = box.getSize(new THREE.Vector3());
    this.center.set(c.x, c.y);
    this.viewH = THREE.MathUtils.clamp(Math.max(s.y * 1.3, (s.x * 1.3) / this.aspect, 4), 2, 600);
    this.updateCamera();
    this.v.poke();
  }

  /** 全部内容（Tilemap 的范围优先，其次所有实体） */
  frameAll(): void {
    const box = new THREE.Box3();
    for (const n of this.v.view.nodes.values()) if (n.components.Tilemap || n.components.Sprite) box.expandByObject(n.node);
    if (box.isEmpty()) box.set(new THREE.Vector3(-8, -4, 0), new THREE.Vector3(8, 6, 0));
    // 很长的关卡：先看左边一屏
    const s = box.getSize(new THREE.Vector3());
    if (s.x > 60) box.max.x = box.min.x + 40;
    this.frame(box);
  }

  // ---------------- 选择 Tilemap ----------------
  private syncTarget(): void {
    const doc = getEditor().doc;
    const sel = getEditor().selection;
    const picked = sel.map((id) => doc?.entities.find((e) => e.id === id)).find((e) => e?.components.Tilemap);
    const t = picked ?? doc?.entities.find((e) => e.components.Tilemap);
    const id = t?.id ?? null;
    const guid = t ? tmData(t.components.Tilemap).tileset : null;
    if (id !== st().target) setSt({ target: id });
    if ((guid ?? null) !== (st().tileset?.guid ?? null)) {
      setSt({ tileset: null });
      if (guid && rpc) void rpc.call<{ tileset: TilesetDoc }>('tileset.get', { guid }).then((r) => setSt({ tileset: { guid, doc: r.tileset } })).catch(() => {});
    }
    const layers = t ? tmData(t.components.Tilemap).layers : [];
    if (st().layer >= layers.length && layers.length) setSt({ layer: 0 });
  }

  // ---------------- 指针 ----------------
  private cellAt(clientX: number, clientY: number, tm: string): [number, number] | null {
    const n = this.v.view.nodes.get(tm)?.node;
    const ent = tilemapOf(tm);
    if (!n || !ent) return null;
    const w = this.worldAt(clientX, clientY);
    const local = n.worldToLocal(new THREE.Vector3(w.x, w.y, 0));
    const cs = tmData(ent.components.Tilemap).cellSize;
    return [Math.floor(local.x / (cs[0] || 1)), Math.floor(local.y / (cs[1] || 1))];
  }

  private showHover(cell: [number, number] | null, tm: string, w = 1, h = 1): void {
    const n = this.v.view.nodes.get(tm)?.node;
    const ent = tilemapOf(tm);
    if (!cell || !n || !ent) { this.hover.visible = false; return; }
    const cs = tmData(ent.components.Tilemap).cellSize;
    n.updateWorldMatrix(true, false);
    const p = new THREE.Vector3(cell[0] * cs[0], cell[1] * cs[1], 0.5).applyMatrix4(n.matrixWorld);
    this.hover.position.set(p.x, p.y, 50);
    this.hover.scale.set(cs[0] * w, cs[1] * h, 1);
    this.hover.visible = true;
    this.v.poke();
  }

  private onDown = (e: PointerEvent) => {
    if (!st().enabled || getEditor().playing) return;
    if (e.button === 1 || e.button === 2) {
      e.preventDefault();
      e.stopImmediatePropagation();
      this.drag = { id: e.pointerId, x: e.clientX, y: e.clientY };
      this.v.canvas.setPointerCapture(e.pointerId);
      return;
    }
    const s = st();
    if (e.button !== 0 || s.tool === 'none') return;
    const tm = s.target;
    const ent = tilemapOf(tm);
    if (!tm || !ent) { toast(translate('场景里没有 Tilemap：先用 tilemap_edit(create=…) 或从资源浏览器拖一个图块集进来')); return; }
    const cell = this.cellAt(e.clientX, e.clientY, tm);
    if (!cell) return;
    e.preventDefault();
    e.stopImmediatePropagation();
    const d = tmData(ent.components.Tilemap);
    if (s.layer >= d.layers.length) { toast(translate('Tilemap 没有图层')); return; }
    if (s.tool === 'pick') {
      const g = new TileGrid(d.layers);
      const t = g.get(s.layer, cell[0], cell[1]);
      if (t >= 0) { setSt({ tile: t, tool: 'brush' }); toast(translate('吸管：图块') + ' ' + t); }
      return;
    }
    if (s.tool === 'fill') { void this.commit(tm, [{ op: 'flood', layer: s.layer, at: cell, tile: s.tile, bound: 2 }], '油漆桶：图块 ' + s.tile); return; }
    const base = new TileGrid(d.layers);
    this.paint = { id: e.pointerId, ops: new Map(), start: cell, last: cell, grid: new TileGrid(d.layers), base, tm, ts: st().tileset?.doc ?? null };
    this.v.canvas.setPointerCapture(e.pointerId);
    this.stroke(cell);
  };

  private onMove = (e: PointerEvent) => {
    if (!st().enabled) return;
    if (this.drag && e.pointerId === this.drag.id) {
      const k = this.viewH / Math.max(1, this.v.canvas.getBoundingClientRect().height);
      this.center.x -= (e.clientX - this.drag.x) * k;
      this.center.y += (e.clientY - this.drag.y) * k;
      this.drag.x = e.clientX; this.drag.y = e.clientY;
      this.updateCamera();
      this.v.poke();
      e.stopImmediatePropagation();
      return;
    }
    const s = st();
    if (s.tool === 'none' || !s.target || getEditor().playing) { if (this.hover.visible) { this.hover.visible = false; this.v.poke(); } return; }
    const cell = this.cellAt(e.clientX, e.clientY, s.target);
    if (this.paint && e.pointerId === this.paint.id && cell) {
      e.stopImmediatePropagation();
      this.stroke(cell);
      return;
    }
    this.showHover(cell, s.target);
  };

  private onUp = (e: PointerEvent) => {
    if (this.drag && e.pointerId === this.drag.id) {
      this.drag = null;
      if (this.v.canvas.hasPointerCapture(e.pointerId)) this.v.canvas.releasePointerCapture(e.pointerId);
      e.stopImmediatePropagation();
      return;
    }
    const p = this.paint;
    if (!p || e.pointerId !== p.id) return;
    e.stopImmediatePropagation();
    this.paint = null;
    if (this.v.canvas.hasPointerCapture(e.pointerId)) this.v.canvas.releasePointerCapture(e.pointerId);
    const s = st();
    if (s.tool === 'rect') {
      const [x0, y0] = p.start, [x1, y1] = p.last;
      const rect: [number, number, number, number] = [Math.min(x0, x1), Math.min(y0, y1), Math.max(x0, x1), Math.max(y0, y1)];
      void this.commit(p.tm, [this.rectOp(rect)], s.rule ? '矩形：规则图块 ' + s.rule : s.random ? '矩形：随机笔刷' : '矩形填充：图块 ' + s.tile);
      return;
    }
    const cells = [...p.ops].map(([k, t]) => { const [x, y] = k.split(',').map(Number); return [x!, y!, t] as [number, number, number]; });
    if (!cells.length) return;
    void this.commit(p.tm, [this.strokeOp(cells)], (s.tool === 'erase' ? '橡皮：' : s.rule ? '规则图块 ' + s.rule + '：' : s.random ? '随机笔刷：' : 'Tilemap 笔刷：') + cells.length + ' 格');
  };

  private onWheel = (e: WheelEvent) => {
    if (!st().enabled || getEditor().playing) return;
    e.preventDefault();
    e.stopImmediatePropagation();
    const before = this.worldAt(e.clientX, e.clientY);
    this.viewH = THREE.MathUtils.clamp(this.viewH * Math.pow(1.0015, e.deltaY), 1, 800);
    this.updateCamera();
    const after = this.worldAt(e.clientX, e.clientY);
    this.center.x += before.x - after.x; this.center.y += before.y - after.y;
    this.updateCamera();
    this.v.poke();
  };

  /** 矩形工具的操作：规则图块 / 随机笔刷 / 单个图块 */
  private rectOp(rect: [number, number, number, number]): TileEditOp {
    const s = st();
    return s.rule ? { op: 'rule', layer: s.layer, rule: s.rule, rect } : s.random ? { op: 'fill', layer: s.layer, rect, random: s.random } : { op: 'fill', layer: s.layer, rect, tile: s.tile };
  }

  /** 笔刷 / 橡皮一笔的操作 */
  private strokeOp(cells: [number, number, number][]): TileEditOp {
    const s = st();
    if (s.rule) return { op: 'rule', layer: s.layer, rule: s.rule, cells: cells.map(([x, y]) => [x, y] as [number, number]), erase: s.tool === 'erase' };
    if (s.random && s.tool !== 'erase') return { op: 'set', layer: s.layer, cells: cells.map(([x, y]) => [x, y, null] as [number, number, null]), random: s.random };
    return { op: 'set', layer: s.layer, cells };
  }

  /** 本地预览：在基础格子上执行同一个操作（和 Core 一样的代码，所见即所得） */
  private preview(op: TileEditOp): void {
    const p = this.paint!;
    p.grid = new TileGrid(p.base.toLayers());
    try { applyTileEdits(p.grid, [op], { tileset: p.ts }); } catch { /* 预览失败不影响提交（提交时 Core 会报具体错误） */ }
  }

  /** 拖动中的一笔：本地预览（不写盘），松手时一次提交 */
  private stroke(cell: [number, number]): void {
    const p = this.paint!;
    const s = st();
    if (s.tool === 'rect') {
      p.last = cell;
      const [x0, y0] = p.start;
      const rect: [number, number, number, number] = [Math.min(x0, cell[0]), Math.min(y0, cell[1]), Math.max(x0, cell[0]), Math.max(y0, cell[1])];
      this.preview(this.rectOp(rect));
      this.showHover([rect[0], rect[1]], p.tm, rect[2] - rect[0] + 1, rect[3] - rect[1] + 1);
    } else {
      // 一笔里两次事件之间插值（Bresenham），快速拖动也不断线
      const tile = s.tool === 'erase' ? -1 : s.tile;
      let [x0, y0] = p.last; const [x1, y1] = cell;
      const dx = Math.abs(x1 - x0), dy = -Math.abs(y1 - y0), sx = x0 < x1 ? 1 : -1, sy = y0 < y1 ? 1 : -1;
      let err = dx + dy;
      const simple = !s.rule && !s.random;
      for (let i = 0; i < 4096; i++) {
        const tt = !simple && s.random && tile >= 0 ? pickWeighted(s.random, cellRandom(x0, y0, 0)) : tile;
        p.ops.set(x0 + ',' + y0, tt);
        if (simple || !s.rule) p.grid.set(s.layer, x0, y0, tt);
        if (x0 === x1 && y0 === y1) break;
        const e2 = 2 * err;
        if (e2 >= dy) { err += dy; x0 += sx; }
        if (e2 <= dx) { err += dx; y0 += sy; }
      }
      if (s.rule) this.preview(this.strokeOp([...p.ops].map(([k, v]) => { const [x, y] = k.split(',').map(Number); return [x!, y!, v] as [number, number, number]; })));
      p.last = cell;
      this.showHover(cell, p.tm);
    }
    this.v.view.twoD.setTilemapGrid(p.tm, p.grid);
    this.v.poke();
  }

  private async commit(tm: string, ops: unknown[], label: string): Promise<void> {
    if (!rpc) return;
    try {
      await rpc.call('tilemap.edit', { scene: getEditor().scene, entity: tm, ops, label });
    } catch (e) {
      addLocalLog('error', translate('Tilemap 编辑失败：') + ((e as Error).message ?? e), 'editor');
      const n = this.v.view.nodes.get(tm);
      if (n) this.v.view.upsert({ ...(getEditor().doc!.entities.find((x) => x.id === tm)!) });
    }
  }

  // ---------------- 每帧 ----------------
  /** 选中框、帧动画预览 */
  update(dt: number): void {
    if (!st().enabled) return;
    for (const b of this.selBoxes) b.removeFromParent();
    this.selBoxes.length = 0;
    if (!getEditor().playing) for (const id of getEditor().selection) {
      const n = this.v.view.nodes.get(id)?.node;
      if (!n || !n.visible) continue;
      const box = new THREE.Box3().expandByObject(n);
      if (box.isEmpty()) continue;
      const h = new THREE.Box3Helper(box, new THREE.Color('#ffa630'));
      h.userData.editorOnly = true;
      (h.material as THREE.Material).depthTest = false;
      h.renderOrder = 9998;
      this.v.view.scene.add(h);
      this.selBoxes.push(h);
    }
    if (st().animPreview && !getEditor().playing) {
      this.animT += dt;
      let changed = false;
      for (const [id, rec] of this.v.view.twoD.sprites) {
        const comps = this.v.view.nodes.get(id)?.components;
        const an = comps?.SpriteAnimator as { clips?: SpriteClip[]; clip?: string; speed?: number; playing?: boolean } | undefined;
        if (!an?.clips?.length || an.playing === false) continue;
        const clip = an.clips.find((c) => c.name === an.clip) ?? an.clips[0]!;
        if (!clip.frames.length) continue;
        const n = Math.floor(this.animT * clip.fps * (an.speed ?? 1));
        const frame = clip.frames[clip.loop ? n % clip.frames.length : Math.min(n, clip.frames.length - 1)]!;
        if (frame !== rec.data.frame) { this.v.view.twoD.applySprite(rec, { ...spriteData(comps!.Sprite), frame }); changed = true; }
      }
      if (changed) this.v.poke();
    }
  }

  /** 网格吸附步长（米）：像素 = 1 / pixelsPerUnit，格子 = 1 */
  snapStep(): number | null {
    const s = st();
    return s.snap === 'off' ? null : s.snap === 'tile' ? 1 : 1 / Math.max(1, s.ppu);
  }
}

// ---------------- 工具栏 ----------------
const TOOLS: [TileTool, string, string][] = [['brush', '笔刷', 'B'], ['rect', '矩形', 'R'], ['fill', '油漆桶', 'G'], ['erase', '橡皮', 'E'], ['pick', '吸管', 'I']];

export function TwoDToolbar() {
  const tx = useText();
  const s = useTwoD();
  const doc = useStore((x) => x.doc);
  const assets = useStore((x) => x.assets);
  const {open, setOpen, ref} = useToolbarMenu();
  const ent = tilemapOf(s.target);
  const layers = ent ? tmData(ent.components.Tilemap).layers : [];
  const ts = s.tileset?.doc;
  const tex = ts?.texture ? assets.find((a) => a.guid === ts.texture) : undefined;
  void doc;
  useEffect(() => {
    if (!s.enabled) return;
    const onKey = (e: KeyboardEvent) => {
      const a = document.activeElement as HTMLElement | null;
      if (a && (a.tagName === 'INPUT' || a.tagName === 'TEXTAREA' || a.tagName === 'SELECT') || e.ctrlKey || e.altKey || getEditor().playing) return;
      if (!st().target) return;
      const t = TOOLS.find(([, , k]) => 'Key' + k === e.code);
      if (t) { setSt({ tool: st().tool === t[0] ? 'none' : t[0] }); e.stopPropagation(); }
      if (e.code === 'Escape') setSt({ tool: 'none' });
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, [s.enabled]);
  return (
    <div ref={ref} className="group menu-wrap two-d-bar">
      <button className={s.enabled ? 'on' : ''} title={tx('切换 2D / 3D 视图') + (s.project2D ? tx('（这是 2D 项目）') : '')} onClick={() => { setOpen(false); editor?.setEnabled(!s.enabled); }}>{s.enabled ? '2D' : '3D'}</button>
      {s.enabled && <>
        <select title={tx('网格吸附（移动手柄）')} value={s.snap} onChange={(e) => setSt({ snap: e.target.value as Snap2D })}>
          <option value="pixel">{tx('吸附：像素（1/')}{s.ppu} {tx('米）')}</option><option value="tile">{tx('吸附：格子（1 米）')}</option><option value="off">{tx('吸附：关')}</option>
        </select>
        <button className={s.tool !== 'none' ? 'on' : ''} title={tx('Tilemap 工具：调色板、笔刷、矩形、油漆桶、橡皮、吸管（一笔 = 一个可撤销事务）')} aria-expanded={open} onClick={() => { setOpen(!open); if (s.tool === 'none' && ent) setSt({ tool: 'brush' }); }}>Tilemap</button>
        <button className={s.animPreview ? 'on' : ''} title={tx('在编辑视图里预览帧动画（SpriteAnimator 的默认片段）')} onClick={() => setSt({ animPreview: !s.animPreview })}>{tx('动画')}</button>
        <button title={tx('显示全部内容')} onClick={() => editor?.frameAll()}>{tx('全部')}</button>
      </>}
      {open && s.enabled && <div className="menu tile-menu">
        {!ent ? <div className="menu-note">{tx('场景里没有 Tilemap：用 MCP 的 tilemap_edit(create=…) 新建，或把图块集从资源浏览器拖进视口')}</div> : <>
          <div className="menu-note">{ent.name}{ts ? '（' + ts.tileSize.join('×') + ' ' + tx('像素，') + ts.count + ' ' + tx('个图块）') : tx('（没有图块集）')}</div>
          <div className="item tools">{TOOLS.map(([t, l, k]) => <button key={t} className={s.tool === t ? 'on' : ''} title={tx.label(l) + '（' + k + '）'} onClick={() => setSt({ tool: s.tool === t ? 'none' : t })}>{tx.label(l)}</button>)}</div>
          <label className="item">{tx('图层')} <select value={s.layer} onChange={(e) => setSt({ layer: Number(e.target.value) })}>{layers.map((l, i) => <option key={i} value={i}>{l.name}{l.collide ? tx('（碰撞）') : ''}</option>)}</select></label>
          {ts?.rules?.length ? <div className="tile-rules" data-testid="tile-rules"><span className="muted">{tx('规则图块：')}</span>{ts.rules.map((r) => <button key={r.name} className={s.rule === r.name ? 'on' : ''} title={tx('自动拼接（') + r.template + ' ' + tx('格模板）：笔刷、矩形、橡皮都会按 8 邻接重新选图块')} onClick={() => setSt({ rule: s.rule === r.name ? null : r.name, random: null, tool: s.tool === 'none' || s.tool === 'pick' || s.tool === 'fill' ? 'brush' : s.tool })}>{r.name}</button>)}</div> : null}
          {s.random && <div className="tile-rules"><span className="muted">{tx('随机笔刷：')}</span>{s.random.map(([t, w]) => <span key={t} className="chip">#{t}×{w}</span>)}<button onClick={() => setSt({ random: null })}>{tx('清除')}</button></div>}
          {ts && <Palette ts={ts} url={tex ? assetUrl(tex) : null} tile={s.rule ? -1 : s.tile} random={s.random} onPick={(t, mod) => {
            if (mod === 'add') { const list = [...(s.random ?? (s.rule ? [] : [[s.tile, 1]] as [number, number][]))]; const i = list.findIndex(([x]) => x === t); if (i >= 0) list[i] = [t, list[i]![1] + 1]; else list.push([t, 1]); setSt({ random: list, rule: null, tool: s.tool === 'none' || s.tool === 'erase' || s.tool === 'pick' ? 'brush' : s.tool }); return; }
            if (mod === 'remove') { const list = (s.random ?? []).filter(([x]) => x !== t); setSt({ random: list.length ? list : null }); return; }
            setSt({ tile: t, rule: null, random: null, tool: s.tool === 'none' || s.tool === 'erase' || s.tool === 'pick' ? 'brush' : s.tool });
          }} />}
          <div className="menu-note">{tx('Ctrl+点击：加入随机笔刷（再点权重 +1）；Alt+点击：移出')}</div>
        </>}
      </div>}
    </div>
  );
}

function Palette({ ts, url, tile, random, onPick }: { ts: TilesetDoc; url: string | null; tile: number; random: [number, number][] | null; onPick: (t: number, mod?: 'add' | 'remove') => void }) {
  const tx = useText();
  const scale = 2;
  const rows = Math.ceil(ts.count / Math.max(1, ts.columns));
  const cell = (t: number) => { const c = t % ts.columns, r = Math.floor(t / ts.columns); return [ts.margin + c * (ts.tileSize[0] + ts.spacing), ts.margin + r * (ts.tileSize[1] + ts.spacing)]; };
  return (
    <div className="tile-palette" style={{ gridTemplateColumns: 'repeat(' + ts.columns + ', ' + ts.tileSize[0] * scale + 'px)' }}>
      {Array.from({ length: ts.count }, (_, t) => {
        const [x, y] = cell(t);
        const props = ts.tiles[String(t)];
        return <div key={t} className={'tile' + (t === tile && !random ? ' on' : '') + (random?.some(([x]) => x === t) ? ' rnd' : '')} title={tx('图块') + ' ' + t + (props?.name ? '：' + props.name : '') + tx('，碰撞') + ' ' + (props?.collide ?? ts.collide) + (props?.shape && props.shape !== 'full' ? '（' + (Array.isArray(props.shape) ? tx('自定义形状') : props.shape) + '）' : '') + (props?.tags?.length ? tx('，标签') + ' ' + props.tags.join('、') : '')}
          style={{ width: ts.tileSize[0] * scale, height: ts.tileSize[1] * scale, backgroundImage: url ? 'url("' + url + '")' : undefined, backgroundPosition: (-x * scale) + 'px ' + (-y * scale) + 'px', backgroundSize: (ts.margin * 2 + ts.columns * (ts.tileSize[0] + ts.spacing)) * scale + 'px ' + (ts.margin * 2 + rows * (ts.tileSize[1] + ts.spacing)) * scale + 'px' }}
          onClick={(e) => onPick(t, e.ctrlKey || e.metaKey ? 'add' : e.altKey ? 'remove' : undefined)} />;
      })}
    </div>
  );
}

/** 调试和自动化测试用 */
export const twoDDebug = {
  state: () => ({ ...st(), tileset: st().tileset ? { guid: st().tileset!.guid, count: st().tileset!.doc.count } : null }),
  set: (p: Partial<TwoDState>) => setSt(p),
  enable: (on: boolean) => editor?.setEnabled(on),
  view: () => editor ? { center: [editor.center.x, editor.center.y], viewH: editor.viewH } : null,
  setView: (cx: number, cy: number, h: number) => { if (!editor) return; editor.center.set(cx, cy); editor.viewH = h; editor.updateCamera(); editor.v.poke(); },
  /** 世界坐标 → 页面坐标（测试里用 Playwright 在视口拖动） */
  toClient: (x: number, y: number) => { if (!editor) return null; const r = editor.v.canvas.getBoundingClientRect(); const a = r.width / r.height; return [r.left + ((x - editor.center.x) / (editor.viewH * a) + 0.5) * r.width, r.top + (0.5 - (y - editor.center.y) / editor.viewH) * r.height]; },
  sprites: () => A.viewport()?.view.twoD.sprites.size ?? 0,
  /** 打开某个实体的动画片段编辑器 */
  openAnim: (id: string | null) => openSpriteAnimEditor(id),
  /** 选中实体（和点选一样） */
  select: (ids: string[]) => A.select(ids),
  /** 精灵合批统计（编辑视图 / 运行中） */
  batches: () => ({ editor: A.viewport()?.view.twoD.batcher.stats ?? null, play: A.viewport()?.play?.view.twoD.batcher.stats ?? null }),
  setBatching: (on: boolean) => { View2D.batchingDefault = on; A.viewport()?.view.twoD.setBatching(on); A.viewport()?.play?.view.twoD.setBatching(on); A.viewport()?.poke(); },
  tilemaps: () => [...(A.viewport()?.view.twoD.tilemaps.values() ?? [])].map((t) => ({ tiles: t.grid.count(), meshes: t.group.children.length, textured: !!t.tex })),
  /** 运行中：脚本同款 tilemap.set / physics2d.raycast（验证运行中改图块即时更新碰撞和画面） */
  playSetTile: (map: string, x: number, y: number, tile: number, layer?: string) => getTwoDBackend()?.tilemap.set(map, x, y, tile, layer) ?? null,
  playRaycast: (o: [number, number], d: [number, number], max = 50) => getTwoDBackend()?.physics.raycast(o, d, max) ?? null,
  playTilemaps: () => [...(A.viewport()?.play?.view.twoD.tilemaps.values() ?? [])].map((t) => ({ tiles: t.grid.count(), version: t.version })),
};