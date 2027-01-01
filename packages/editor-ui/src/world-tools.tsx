import { translate, useText } from './i18n';
import { NumberInput, ColorInput } from './panels';
// 编辑器的大场景工具（docs/05 第 6 节）：地形笔刷（抬高/降低/平滑/压平/绘制图层）、植被笔刷（刷/擦）、导航网格显示、样条和区域的点编辑。
// 工具参数放在工具栏的弹出层里，不进 Details（05 第 2 节）。笔刷精度只影响手感，存储分辨率固定。
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { roadEnds, candidates, nearest, snapOp, moveSeam, mate } from './road-snap';
import { entityMatrices, transformPoint, type RoadData } from '@aige/core';
import { selectCurvePoint } from './curve-selection';
import { is2D } from './two-d-editor';
import { openTerrainDialog } from './terrain-dialog';
import { create } from 'zustand';
import * as THREE from 'three/webgpu';
import { defaultsOf, getComponentDef, diff3, splineHandles, splinePitch, pitchHandles, type CurveData, defaultFoliageType, FOLIAGE_MESHES, MAX_LAYERS, type WorldSettings, applyTerrainOp, TerrainField, getNavigationBackend, worldSettingsOf, type TerrainChunk, type TerrainOp, type Vec3 } from '@aige/core';
import { fromBase64, NavRuntime, setDefaultWorldSource, setFoliageDensityScale, type TerrainChunkData, type Viewport as _V } from './world-deps';
import * as A from './actions';
import type { Rpc } from './rpc';
import { get as getEditor, addLocalLog, toast, useStore } from './store';
import type { Viewport } from './viewport';

export type WorldTool = 'none' | 'terrain' | 'foliage';
export type TerrainMode = 'raise' | 'lower' | 'smooth' | 'flatten' | 'paint' | 'tint';

interface WorldToolState {
  tool: WorldTool;
  mode: TerrainMode;
  radius: number;
  strength: number;
  falloff: number;
  amount: number;
  color: string;
  heightLayer:string;
  layer: number;
  slopeMin: number;
  slopeMax: number;
  foliageType: string;
  density: number;
  erase: boolean;
  navVisible: boolean;
}

export const useWorldTool = create<WorldToolState>(() => ({ tool: 'none', mode: 'raise', heightLayer:'', radius: 6, strength: 0.5, falloff: 0.5, amount: 1, color: '#c5e49d', layer: 1, slopeMin: 0, slopeMax: 90, foliageType: '', density: 0.05, erase: false, navVisible: false }));
const wt = () => useWorldTool.getState();
const setWt = useWorldTool.setState;
void (null as unknown as _V);

let rpc: Rpc | null = null;

/** 编辑器的大场景数据来源：走 Core 的 RPC（拿到 Core 内存里最新的数据） */
export function installWorldSource(r: Rpc): void {
  rpc = r;
  // 运行中按正在运行的场景取数据（运行中可以用 scene.load / 传送点切到另一个大场景），否则取编辑器打开的场景
  const sceneOf = () => { const v = A.viewport() as unknown as { play: unknown; playRt?: { scene?: string } | null } | null; return (v?.play && v.playRt?.scene) || getEditor().scene; };
  setDefaultWorldSource({
    terrain: async (keys) => {
      const res = await r.call<{ chunks: { key: string; version: number; heights: string; splat0: string; splat1: string; splat2?: string; splat3?: string; tint?: string }[] }>('terrain.get', { scene: sceneOf(), chunks: keys });
      return res.chunks.map((c): TerrainChunkData => {
        const hb = fromBase64(c.heights), base = fromBase64(c.splat0);
        return { key: c.key, version: c.version, tint: c.tint ? fromBase64(c.tint) : undefined, heights: new Uint16Array(hb.buffer, hb.byteOffset, hb.byteLength / 2), splat: [base, fromBase64(c.splat1), c.splat2 ? fromBase64(c.splat2) : new Uint8Array(base.length), c.splat3 ? fromBase64(c.splat3) : new Uint8Array(base.length)] };
      });
    },
    foliage: async (keys) => {
      const res = await r.call<{ chunks: { key: string; types: Record<string, number[]> }[] }>('foliage.get', { scene: sceneOf(), chunks: keys });
      return new Map(res.chunks.map((c) => [c.key, c.types] as const));
    },
    navmesh: async () => {
      const res = await r.call<{ data: string | null }>('navmesh.get', { scene: sceneOf() });
      return res.data ? fromBase64(res.data) : null;
    },
  });
}

/** Core 广播的大场景事件 */
export function onWorldEvent(e: { type: string; scene?: string; chunks?: string[] }): void {
  const v = A.viewport();
  if (!v || e.scene !== getEditor().scene) return;
  if (e.type === 'terrain.changed') { void v.view.world?.refreshTerrain(e.chunks ?? []); if (brush && !brush.active) brush.snapshot.clear(); }
  if (e.type === 'foliage.changed') void v.view.world?.refreshFoliage(e.chunks ?? []);
  if (e.type === 'navmesh.changed' && wt().navVisible) void showNavMesh(v, true);
}

// ---------------- 导航网格显示 ----------------
let navMesh: THREE.Mesh | null = null;
export async function showNavMesh(v: Viewport, on: boolean): Promise<void> {
  navMesh?.removeFromParent();
  navMesh?.geometry.dispose();
  navMesh = null;
  setWt({ navVisible: on });
  if (!on || !rpc) return;
  const res = await rpc.call<{ data: string | null; meta: { stats: { tiles: number; polygons: number; coverage: number | null } } | null }>('navmesh.get', { scene: getEditor().scene });
  if (!res.data) { toast(translate('还没有烘焙导航网格：用 navmesh_bake')); return; }
  const nav = await NavRuntime.load(fromBase64(res.data));
  const dm = nav.debugMesh();
  nav.dispose();
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.BufferAttribute(dm.positions, 3));
  g.setIndex(new THREE.BufferAttribute(dm.indices, 1));
  const m = new THREE.Mesh(g, new THREE.MeshBasicNodeMaterial({ color: '#1fd4ff', transparent: true, opacity: 0.35, depthWrite: false, polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -2 }));
  m.position.y = 0.05;
  m.renderOrder = 5;
  m.userData.editorOnly = true;
  navMesh = m;
  v.view.scene.add(m);
  const st = res.meta?.stats;
  if (st) toast(translate('导航网格：') + st.tiles + ' ' + translate('个 Tile，') + st.polygons + ' ' + translate('个多边形') + (st.coverage !== null ? translate('，覆盖') + ' ' + Math.round(st.coverage * 100) + '%' : ''));
}

// ---------------- 笔刷 ----------------
class Brush {
  active = false;
  points: [number, number][] = [];
  /** 笔画开始时的地形快照（本地预览每次都从它重新计算，结果和 Core 一致） */
  snapshot = new Map<string, TerrainChunk>();
  cursor: THREE.Mesh;
  private raf = 0;
  private handleFrame=0;
  private pendingMove:PointerEvent|null=null;
  private flushMove=()=>{
    this.handleFrame=0;
    const e=this.pendingMove;
    this.pendingMove=null;
    if (e && this.dragHandle?.mesh.parent) {
      this.dragMove(e);
      // 捕获阶段拦截了视口的普通输入监听，预览更新后显式唤醒按需渲染。
      this.v.poke();
    }
  };

  private hint?:HTMLDivElement;
  private connection?:{
    source:ReturnType<typeof roadEnds>[number];
    peer?:ReturnType<typeof mate>;
    target?:ReturnType<typeof nearest>;
    pool:ReturnType<typeof roadEnds>;
    neighbor:Vec3;
    detach:boolean;
  };
  private dragHandle: { id: string; component: 'Spline' | 'RegionVolume' | 'RoadJunction'; index: number; side?: 'incoming'|'outgoing'; axis?:'y'|'roll'|'pitch'; angle?:number; startX:number; startY:number; origin:THREE.Vector3; mesh: THREE.Object3D; plane: THREE.Plane } | null = null;

  constructor(readonly v: Viewport) {
    this.cursor = new THREE.Mesh(new THREE.RingGeometry(0.96, 1, 64).rotateX(-Math.PI / 2), new THREE.MeshBasicNodeMaterial({ color: '#ffd166', depthTest: false, transparent: true }));
    this.cursor.renderOrder = 20;
    this.cursor.visible = false;
    this.cursor.userData.editorOnly = true;
    v.view.scene.add(this.cursor);
    v.canvas.addEventListener('pointerdown', this.down, true);
    v.canvas.addEventListener('pointermove', this.move, true);
    v.canvas.addEventListener('pointerup', this.up, true);
    v.canvas.addEventListener('pointerleave', () => { this.cursor.visible = false; });
  }

  dispose(): void {
    this.v.canvas.removeEventListener('pointerdown', this.down, true);
    this.v.canvas.removeEventListener('pointermove', this.move, true);
    this.v.canvas.removeEventListener('pointerup', this.up, true);
    cancelAnimationFrame(this.handleFrame);
    cancelAnimationFrame(this.raf);
    this.pendingMove=null;
    this.hint?.remove();
    this.cursor.removeFromParent();
  }

  private ray(e: PointerEvent): THREE.Raycaster {
    const r = this.v.canvas.getBoundingClientRect();
    const ray = new THREE.Raycaster();
    ray.setFromCamera(new THREE.Vector2(((e.clientX - r.left) / r.width) * 2 - 1, -((e.clientY - r.top) / r.height) * 2 + 1), this.v.camera);
    return ray;
  }

  private hit(e: PointerEvent): THREE.Vector3 | null {
    const w = this.v.view.world;
    return w ? w.raycast(this.ray(e)) : null;
  }

  private enabled(): boolean { return wt().tool !== 'none' && !!this.v.view.world && !getEditor().playing; }

  private down = (e: PointerEvent) => {
    if (e.button !== 0 || e.altKey) return;
    if (!this.enabled()) { this.tryHandle(e); return; }
    const brush=wt();
    if(brush.tool==='terrain' && brush.heightLayer && brush.mode!=='paint' && brush.mode!=='tint'){
      const layer=worldSettingsOf(getEditor().doc)?.heightLayers?.find(l=>l.id===brush.heightLayer);
      if(!layer?.visible || !layer.opacity || layer.owner){
        e.stopImmediatePropagation();
        toast(translate('当前高度层不可写，请启用绘制或选择其他雕刻层'));
        return;
      }
    }
    const p = this.hit(e);
    if (!p) return;
    e.stopImmediatePropagation();
    this.v.canvas.setPointerCapture(e.pointerId);
    this.active = true;
    this.v.poke();
    this.points = [[p.x, p.z]];
    this.snapshot.clear();
    this.preview();
  };

  private move = (e: PointerEvent) => {
    if (this.dragHandle) {
      e.stopImmediatePropagation();
      this.pendingMove=e;
      if (!this.handleFrame) this.handleFrame=requestAnimationFrame(this.flushMove);
      return;
    }
    if (!this.enabled()) { this.cursor.visible = false; return; }
    this.v.poke();
    const p = this.hit(e);
    if (p) {
      this.cursor.visible = true;
      this.cursor.position.set(p.x, p.y + 0.1, p.z);
      const r = wt().radius;
      this.cursor.scale.set(r, 1, r);
      (this.cursor.material as THREE.MeshBasicNodeMaterial).color.set(wt().tool === 'foliage' ? (wt().erase ? '#ff6b6b' : '#7bd389') : '#ffd166');
    }
    if (!this.active || !p) return;
    e.stopImmediatePropagation();
    const last = this.points[this.points.length - 1]!;
    if (Math.hypot(p.x - last[0], p.z - last[1]) < Math.max(0.3, wt().radius * 0.3)) return;
    this.points.push([p.x, p.z]);
    if (!this.raf) this.raf = requestAnimationFrame(() => { this.raf = 0; this.preview(); });
  };

  private up = (e: PointerEvent) => {
    if (this.dragHandle) {
      e.stopImmediatePropagation();
      cancelAnimationFrame(this.handleFrame);
      this.flushMove();
      void this.dragEnd();
      return;
    }
    if (!this.active) return;
    e.stopImmediatePropagation();
    this.active = false;
    if(this.raf) { cancelAnimationFrame(this.raf); this.raf=0; }
    void this.commit();
  };

  private op(): TerrainOp {
    const s = wt();
    return { op: s.mode, color: s.mode === 'tint' ? s.color : undefined, points: this.points.map((p) => [Math.round(p[0] * 100) / 100, Math.round(p[1] * 100) / 100]), radius: s.radius, strength: s.strength, falloff: s.falloff, amount: s.amount, layer: s.layer,
      slope: s.mode === 'paint' && (s.slopeMin > 0 || s.slopeMax < 90) ? [s.slopeMin, s.slopeMax] : undefined };
  }

  /** 本地预览：从快照重新计算整笔，替换已加载区块的地形 */
  private preview(): void {
    if (wt().tool !== 'terrain') return;
    const w = this.v.view.world;
    if (!w) return;
    const op = this.op();
    // 在笔画初始快照上计算，避免每帧先重建旧网格再重建新网格。
    const settings = { ...w.settings, chunks: [...w.chunks.keys()].filter(key => w.terrainOf(key)) };
    const base = new TerrainField(settings, (key) => this.snapshot.get(key) ?? w.terrainOf(key));
    if (op.op === 'flatten' && op.height === undefined) op.height = base.heightAt(this.points[0]![0], this.points[0]![1]);
    const touched = new Map<string, TerrainChunk>();
    applyTerrainOp(base, op, (k) => {
      let c = touched.get(k);
      if (!c) {
        const cur = base.get(k)!;
        if (!this.snapshot.has(k)) this.snapshot.set(k, cur.clone());
        c = cur.clone(op.op === 'tint');
        touched.set(k, c);
      }
      return c;
    });
    for (const [k, original] of this.snapshot) w.setTerrainData(k, touched.get(k) ?? original.clone(), op.op === 'tint');
  }

  private async commit(): Promise<void> {
    const points=this.points, snapshot=this.snapshot;
    this.snapshot=new Map();
    const s = wt();
    const scene = getEditor().scene;
    try {
      if (s.tool === 'terrain') {
        const op = this.op();
        if (op.op === 'flatten') op.height = this.v.view.world?.field.heightAt(this.points[0]![0], this.points[0]![1]);
        const names: Record<TerrainMode, string> = { raise: '抬高', lower: '降低', smooth: '平滑', flatten: '压平', paint: '绘制图层', tint: '绘制颜色' };
        await rpc!.call('terrain.edit', { scene, heightLayer:s.heightLayer, ops: [op], label: '地形笔刷：' + names[op.op as TerrainMode] });
      } else if (s.tool === 'foliage') {
        const circle = (p: [number, number]) => Array.from({ length: 16 }, (_, i) => [p[0] + Math.cos((i / 16) * Math.PI * 2) * s.radius, p[1] + Math.sin((i / 16) * Math.PI * 2) * s.radius] as [number, number]);
        if (s.erase) await rpc!.call('foliage.scatter', { scene, action: 'erase', erase: { polygons: this.points.map(circle), types: s.foliageType ? [s.foliageType] : undefined }, label: '擦除植被' });
        else {
          if (!s.foliageType) { toast(translate('请先选择或新增植被种类')); return; }
          const rules = this.points.map((p) => ({ type: s.foliageType, density: s.density, polygon: circle(p), minSpacing: 1 / Math.sqrt(s.density) * 0.6, seed: Math.floor(Math.random() * 1e6) }));
          await rpc!.call('foliage.scatter', { scene, rules, label: '植被笔刷：' + s.foliageType });
        }
      }
    } catch (e) {
      toast(translate('笔刷失败：')+((e as Error).message??e));
      addLocalLog('error', translate('笔刷失败：') + ((e as Error).message ?? e));
      const w = this.v.view.world;
      if (scene===getEditor().scene && points===this.points) {
        for (const [k,c] of snapshot) w?.setTerrainData(k,c.clone());
      }
    } finally {
      if(points===this.points) this.points = [];
    }
  }

  // ---- 样条 / 区域的点：拖动选中实体的控制点；按住 Ctrl 在地面点击给选中的样条追加点 ----
  private tryHandle(e: PointerEvent): boolean {
    const sel = getEditor().selection;
    if (sel.length !== 1 || getEditor().playing) return false;
    const node = this.v.view.nodes.get(sel[0]!)?.node;
    if (!node) return false;
    const handles: THREE.Object3D[] = [];
    node.traverse((o) => { if (o.visible && o.parent?.visible && o.userData.handle?.id === sel[0]) handles.push(o); });
    if (!handles.length) return false;
    const ray = this.ray(e);
    const hits = ray.intersectObjects(handles, false);
    const h = hits.find(hit=>hit.object.userData.rollKnob || hit.object.userData.pitchKnob) ?? hits[0];
    if (h) {
      e.stopImmediatePropagation();
      this.v.canvas.setPointerCapture(e.pointerId);
      this.v.poke();
      const handle=h.object.userData.handle;
      if (handle.component!=='RegionVolume') selectCurvePoint(handle.id,handle.index);
      if (handle.component==='Spline') {
        const s=getEditor().doc?.entities.find(e=>e.id===handle.id)?.components.Spline as import('@aige/core').RoadData;
        if ((handle.index===0 && s.startJunction) || (handle.index===s.points.length-1 && s.endJunction)) {
          toast(translate('该端点已连接，请拖动路口入口或先断开连接'));
          return true;
        }
      }
      this.connection=undefined;
      if(handle.component==='Spline' && !handle.side && (!handle.axis || handle.axis==='y')){
        const ends=roadEnds(getEditor().doc!.entities);
        const source=ends.find(t=>t.id===handle.id && t.i===handle.index);
        if(source) this.connection={source,peer:mate(ends,source.id,source.i),pool:candidates(ends,source.id),
          neighbor:transformPoint(source.m,source.s.points[source.i?source.i-1:1]!),detach:false};
      }
      const wp = h.object.getWorldPosition(new THREE.Vector3());
      this.dragHandle = { ...h.object.userData.handle, startX:e.clientX, startY:e.clientY, origin:wp, mesh: h.object, plane: new THREE.Plane(new THREE.Vector3(0, 1, 0), -wp.y) };
      return true;
    }
    const doc = getEditor().doc;
    const ent = doc?.entities.find((x) => x.id === sel[0]);
    const component = ent?.components.Spline ? 'Spline' : 'RegionVolume';
    if (e.ctrlKey && ent && (component === 'Spline' || (ent.components.RegionVolume as { shape?: string })?.shape === 'polygon')) {
      const p = this.v.view.world?.raycast(ray) ?? ray.ray.intersectPlane(new THREE.Plane(new THREE.Vector3(0, 1, 0), 0), new THREE.Vector3());
      if (!p) return false;
      e.stopImmediatePropagation();
      if (component==='Spline' && (ent.components.Spline as import('@aige/core').RoadData).endJunction) {
        toast(translate('终点已连接路口，请使用段中插点或先断开终点'));
        return true;
      }
      const local = node.worldToLocal(p.clone());
      if (component === 'RegionVolume') local.y = 0;
      const pts = [...((ent.components[component] as CurveData).points ?? defaultsOf(getComponentDef(component)!).points as Vec3[]), [local.x, local.y, local.z].map((n) => Math.round(n * 100) / 100) as Vec3];
      const s=ent.components.Spline as RoadData|undefined;
      if(doc && component==='Spline' && s?.road && !s.closed){
        const ends=roadEnds(doc.entities);
        if(mate(ends,ent.id,s.points.length-1)) { toast(translate('终点已连接，请从空闲端续建')); return true; }
        const m=entityMatrices(doc.entities)(ent.id);
        const t=nearest(candidates(ends,ent.id),p.toArray(),transformPoint(m,s.points.at(-1)!));
        if(t){
          void A.edit('追加并连接道路',[snapOp(ent.id,{...s,points:pts},pts.length-1,m,t)]);
          selectCurvePoint(ent.id,pts.length-1);
          return true;
        }
      }
      void A.setPath(ent.id, 'components.' + component + '.points', pts);
      return true;
    }
    return false;
  }

  private dragMove(e: PointerEvent): void {
    const d = this.dragHandle!;
    if (d.axis==='pitch') {
      const s=getEditor().doc?.entities.find(x=>x.id===d.id)?.components.Spline as CurveData;
      if(!s?.points[d.index]) return;
      const degrees=splinePitch(s,d.index)+(d.startY-e.clientY)*.5;
      d.angle=Math.max(-89,Math.min(89,Math.round(degrees*10)/10));
      d.mesh.parent!.userData.previewCurve(d.index,undefined,d.mesh.position,undefined,d.angle);
      return;
    }
    if (d.axis==='roll') {
      const s=getEditor().doc?.entities.find(x=>x.id===d.id)?.components.Spline as CurveData;
      d.angle=Math.max(-89,Math.min(89,Math.round(((s.roll?.[d.index]??0)+(e.clientX-d.startX)*.5)*10)/10));
      d.mesh.parent!.userData.previewCurve(d.index,undefined,new THREE.Vector3(...s.points[d.index]!),d.angle);
      return;
    }
    const p = d.axis==='y'?d.origin.clone():this.ray(e).ray.intersectPlane(d.plane, new THREE.Vector3());
    if (!p) return;
    const w = this.v.view.world;
    if (d.component === 'Spline' && (d.axis==='y'||e.shiftKey)) p.copy(d.origin).setY(d.origin.y + (d.startY-e.clientY)*0.04);
    else if (w && d.component==='RegionVolume') p.y = w.field.heightAt(p.x, p.z);
    const c=this.connection;
    if(c){
      c.detach=e.altKey;
      c.target=(c.peer || e.altKey || e.shiftKey || d.axis) ? undefined : nearest(c.pool,p.toArray(),c.neighbor);
      if(c.target) p.fromArray(c.target.at);
      const label=c.target ? translate('吸附 ·') + ' '+c.target.name+(c.target.i?' ' + translate('终点'):' ' + translate('起点')) :
        c.peer ? (c.detach?translate('断开连接'):translate('联动 ·') + ' '+c.peer.name+' ' + translate('· Alt 断开')) : '';
      if(label){
        if(!this.hint){
          this.hint=document.createElement('div');
          this.hint.style.cssText='position:fixed;z-index:9999;pointer-events:none;background:#123c39;color:#a9ffdd;padding:5px 9px;border-radius:5px;font-size:12px';
          document.body.append(this.hint);
        }
        this.hint.textContent=label;
        this.hint.style.left=e.clientX+14+'px';
        this.hint.style.top=e.clientY+12+'px';
      }else {this.hint?.remove();this.hint=undefined;}
    }
    const group=d.mesh.parent!;
    d.mesh.position.copy(group.worldToLocal(p.clone()));
    d.mesh.userData.previewPort?.(d.mesh.position);
    group.userData.previewCurve?.(d.index,d.side,d.mesh.position);
  }

  private async dragEnd(): Promise<void> {
    const d = this.dragHandle!;
    this.dragHandle = null;
    const c=this.connection;
    this.connection=undefined;
    this.hint?.remove(); this.hint=undefined;
    const ent = getEditor().doc?.entities.find((x) => x.id === d.id);
    if (!ent) return;
    const data={...defaultsOf(getComponentDef(d.component)!),...ent.components[d.component] as object};
    if (d.axis==='pitch') {
      if(d.angle!==undefined){
        const s=data as unknown as CurveData;
        const {incoming,outgoing}=pitchHandles(s,d.index,d.angle);
        await A.edit('调整控制点俯仰',[{op:'update',id:d.id,set:{'components.Spline.incoming':incoming,'components.Spline.outgoing':outgoing}}]);
      }
      return;
    }
    if (d.axis==='roll') {
      if (d.angle!==undefined) {
        const s=data as unknown as CurveData;
        await A.setPath(d.id,'components.Spline.roll',s.points.map((_,i)=>i===d.index?d.angle!:s.roll?.[i]??0));
      }
      return;
    }
    if (d.mesh.getWorldPosition(new THREE.Vector3()).distanceToSquared(d.origin)<1e-12) return;
    if(c?.target){
      await A.edit('吸附道路端点',[snapOp(d.id,c.source.s,d.index,c.source.m,c.target)]);
      return;
    }
    if(c?.peer && !c.detach){
      await A.edit('移动道路接点',moveSeam(c.source,c.peer,d.mesh.getWorldPosition(new THREE.Vector3()).toArray()));
      return;
    }
    const lp = d.mesh.position;
    if (d.component==='RoadJunction') {
      const ports=[...data.ports as Vec3[]];
      if (Math.hypot(lp.x,lp.z)<.1) {
        d.mesh.position.copy(d.mesh.parent!.worldToLocal(d.origin));
        d.mesh.userData.previewPort(d.mesh.position);
        toast(translate('请让路口入口离开中心'));
        return;
      }
      ports[d.index]=[+lp.x.toFixed(3),ports[d.index]![1],+lp.z.toFixed(3)];
      await A.setPath(d.id,'components.RoadJunction.ports',ports);
      return;
    }
    const pts = [...data.points as Vec3[]];
    if (d.side) {
      const offsets=splineHandles(data as unknown as CurveData)[d.side];
      offsets[d.index]=diff3(lp.toArray(),pts[d.index]!);
      await A.setPath(d.id, 'components.Spline.'+d.side,offsets);
      return;
    }
    pts[d.index] = [lp.x, d.component === 'Spline' ? lp.y : pts[d.index]![1], lp.z].map((n) => Math.round(n * 100) / 100) as Vec3;
    await A.setPath(d.id, 'components.' + d.component + '.points', pts);
  }
}

let brush: Brush | null = null;
export function attachWorldTools(v: Viewport | null): void {
  brush?.dispose();
  brush = v ? new Brush(v) : null;
}

// ---------------- 工具栏 ----------------
function ScaleControls({ scale, save }: { scale: [number, number]; save: (value: [number, number]) => void }) {
  const tx = useText();
  const [lo, setLo] = useState(String(scale[0])), [hi, setHi] = useState(String(scale[1]));
  const valid = Number.isFinite(+lo) && Number.isFinite(+hi) && +lo > 0 && +hi >= +lo;
  return <>
    <label className="world-field">{tx('最小缩放')}<NumberInput positive step={.1} value={+lo} onCommit={v=>setLo(String(v))}/></label>
    <label className="world-field">{tx('最大缩放')}<NumberInput min={+lo} step={.1} value={+hi} onCommit={v=>setHi(String(v))}/></label>
    {!valid && <small>{tx('最小值必须大于零，最大值不能小于最小值。')}</small>}
    <button disabled={!valid || (+lo === scale[0] && +hi === scale[1])} onClick={() => save([+lo, +hi])}>{tx('应用到新刷植被')}</button>
  </>;
}

function WorldAssets({ world, paint }: { world: WorldSettings; paint: boolean }) {
  const tx = useText();
  const assets = useStore(s => s.assets);
  const brush = useWorldTool();
  const [busy, setBusy] = useState(false);
  const [filter, setFilter] = useState('');
  const search = <label className="world-field">{paint ? tx('搜索纹理') : tx('搜索模型')}<input type="search" placeholder={tx('文件名或路径')} value={filter} onChange={e => setFilter(e.target.value)} /></label>;
  const layer = world.layers[brush.layer];
  const plant = world.foliage.find(f => f.id === brush.foliageType);
  const save = async (set: Partial<WorldSettings>, after?: () => void) => {
    if (!rpc || busy) return;
    setBusy(true);
    try {
      await rpc.call('world.configure', { scene: getEditor().scene, set, label: paint ? '修改地形图层' : '修改植被种类' });
      after?.();
    } catch (e) { toast((e as Error).message); }
    finally { setBusy(false); }
  };
  const patchLayer = (patch: Partial<WorldSettings['layers'][number]>) => save({ layers: world.layers.map(l => l === layer ? { ...l, ...patch } : l) });
  const patchPlant = (patch: Partial<WorldSettings['foliage'][number]>) => save({ foliage: world.foliage.map(f => f === plant ? { ...f, ...patch } : f) });
  const asset = (label: string, guid: string | null, change: (value: string | null) => void, type=paint?'texture':'model') => {
    const choices = assets.filter(a => a.type === type);
    const query = filter.trim().toLowerCase();
    const matches = choices.filter(a => a.path.toLowerCase().includes(query));
    const current = choices.find(a => a.guid === guid);
    return <label className="world-field">{label}<select value={guid ?? ''} onChange={e => change(e.target.value || null)}>
      <option value="">{type!=='model' ? tx('使用默认值') : tx('使用内置模型')}</option>
      {guid && !choices.some(a => a.guid === guid) && <option value={guid}>{tx('资产缺失')}</option>}
      {current && !matches.includes(current) && <option value={guid!}>{current.path}{tx('（当前）')}</option>}
      {query && !matches.length && <option disabled>{tx('没有匹配资源')}</option>}
      {matches.map(a => <option key={a.guid} value={a.guid}>{a.path}</option>)}
    </select></label>;
  };
  return <fieldset disabled={busy} className="world-assets">
    {paint ? <>
      <button disabled={world.layers.length >= MAX_LAYERS} onClick={() => {
        const index = world.layers.length;
        void save({ layers: [...world.layers, { name: '图层 ' + (index + 1), color: '#998969', texture: null, packed: null, tiling: 4 }] }, () => setWt({ layer: index }));
      }}>{tx('＋ 添加图层 ·')} {world.layers.length}/{MAX_LAYERS}</button>
      {layer && <>
        <label className="world-field">{tx('图层名')}<input key={brush.layer + layer.name} defaultValue={layer.name} onBlur={e => { const name = e.target.value.trim(); if (name && name !== layer.name) void patchLayer({ name }); }} /></label>
        {search}
        {asset(tx('颜色 RGB · 高度 A'), layer.texture, texture => void patchLayer({ texture }))}
        {asset(tx('法线 RG · 粗糙 B · AO A'), layer.packed ?? null, packed => void patchLayer({ packed }))}
        <label className="world-field">{tx('平铺尺寸（米）')}<NumberInput min={.1} step={.1} value={layer.tiling} onCommit={tiling=>void patchLayer({tiling})}/></label>
      </>}
    </> : <>
      <button onClick={() => {
        const id = 'plant_' + crypto.randomUUID().slice(0, 8);
        void save({ foliage: [...world.foliage, defaultFoliageType(id, 'bush', { name: '植被 ' + (world.foliage.length + 1) })] }, () => setWt({ foliageType: id, erase: false }));
      }}>{tx('＋ 新增植被种类')}</button>
      {plant && <>
        <ScaleControls key={plant.id + plant.scale.join(',')} scale={plant.scale} save={scale => void patchPlant({ scale })} />
        <label className="world-field">{tx('名称')}<input key={plant.id + plant.name} defaultValue={plant.name} onBlur={e => { const name = e.target.value.trim(); if (name && name !== plant.name) void patchPlant({ name }); }} /></label>
        {search}
        {asset(tx('自定义模型'), plant.model, model => void patchPlant({ model }))}
        {asset(tx('植被材质'), plant.material ?? null, material => void patchPlant({ material }), 'material')}
        <label className="world-field">{tx('内置模型')}<select disabled={!!plant.model} value={plant.mesh} onChange={e => void patchPlant({ mesh: e.target.value as typeof plant.mesh })}>
          {FOLIAGE_MESHES.map((m,i) => <option key={m} value={m}>{[tx('树木'),tx('松树'),tx('灌木'),tx('草'),tx('岩石'),tx('花')][i]}</option>)}
        </select></label>
      </>}
    </>}
    <small>{paint ? tx('在「资源」中导入纹理，建议使用 RGBA PNG。') : tx('在「资源」中导入静态模型，替换后保留摆放位置。')}</small>
  </fieldset>;
}

function HeightLayers({world}:{world:WorldSettings}) {
  const tx = useText();
  const layers=world.heightLayers??[], current=useWorldTool(s=>s.heightLayer);
  const entities=useStore(s=>s.doc?.entities);
  const entityIds=useMemo(()=>new Set(entities?.map(e=>e.id)),[entities]);
  const [busy,setBusy]=useState(false);
  const [filter,setFilter]=useState('');
  const disabled=layers.find(l=>l.id===current && (!l.visible || !l.opacity));
  async function change(action:string,id?:string,patch:Record<string,unknown>={}) {
    const scene=getEditor().scene;
    setBusy(true);
    try {
      const res=await A.getRpc().call<{id:string}>('terrain.heightLayer',{scene,action,id,...patch});
      if(scene!==getEditor().scene) return;
      if(action==='add') { setFilter(''); setWt({heightLayer:res.id}); }
      if(action==='remove' && id===wt().heightLayer) setWt({heightLayer:''});
    } catch(e) {toast((e as Error).message);}
    finally {setBusy(false);}
  }
  const choose=(id:string)=>setWt({heightLayer:id});
  return <fieldset className="height-stack" disabled={busy}>
    <div><b>{tx('高度层')}</b><button onClick={()=>void change('add')}>{tx('＋ 雕刻层')}</button></div>
    <label className="world-field">{tx('笔刷写入')}<select aria-label={tx('笔刷写入')} value={current} onChange={e=>choose(e.target.value)}>
      <option value="">{tx('基础高度')}</option>
      {layers.filter(l=>!l.owner).map(l=><option key={l.id} value={l.id}>{l.name}{!l.visible?tx('（隐藏）'):!l.opacity?tx('（强度为零）'):''}</option>)}
    </select></label>
    {disabled && <div className="height-warning">{tx('当前层')}{!disabled.visible?tx('已隐藏'):tx('强度为零')}{tx('，笔刷暂停。')}
      <button onClick={()=>void change('update',disabled.id,{visible:true,opacity:disabled.opacity||1})}>{tx('启用绘制')}</button></div>}
    {layers.length>6 && <input className="layer-search" type="search" aria-label={tx('搜索高度层')} placeholder={tx('搜索雕刻层或道路名称')} value={filter} onChange={e=>setFilter(e.target.value)}/>}
    <section className="height-list">
    {layers.filter(l=>layers.length<=6 || l.name.toLowerCase().includes(filter.trim().toLowerCase())).map(l=>{
      const owner=l.owner && !l.detached && entityIds.has(l.owner);
      return <div key={l.id} className={'height-row'+(current===l.id?' active':'')}>
        <input type="checkbox" title={tx('显示高度层')} checked={l.visible} onChange={e=>void change('update',l.id,{visible:e.target.checked})}/>
        {l.owner ? (owner ? <button title={tx('定位关联道路')} onClick={()=>A.select([l.owner!])}>{tx('道路')}</button>
          : <span title={tx('原路面已删除，勾选可单独恢复保留的地形高度')}>{tx('留存')}</span>)
          : <button aria-pressed={current===l.id} title={tx('写入') + ' '+l.name} onClick={()=>choose(l.id)}>{current===l.id?tx('绘制中'):tx('绘制')}</button>}
        <input type="text" title={tx('图层名称')} onFocus={()=>{if(!l.owner) choose(l.id);}} key={l.name} defaultValue={l.name} onKeyDown={e=>{if(e.key==='Enter')e.currentTarget.blur();}}
          onBlur={e=>{if(e.target.value.trim() && e.target.value!==l.name)void change('update',l.id,{name:e.target.value});else e.target.value=l.name;}}/>
        <NumberInput min={0} max={100} step={1} label={tx('图层强度（%）')} value={l.opacity*100} onCommit={v=>void change('update',l.id,{opacity:v/100})}/>%
        <button title={tx('移除图层，保留下层高度（可撤销）')} onClick={()=>void change('remove',l.id)}>{tx('移除')}</button>
      </div>;
    })}
    </section>
    <small>{tx('选「绘制」切换雕刻层。道路和留存层覆盖雕刻，取消勾选可查看下层。')}</small>
  </fieldset>;
}

export function WorldToolbar() {
  const tx = useText();
  const doc = useStore((st) => st.doc);
  const s = useWorldTool();
  const [open, setOpen] = useState<WorldTool>('none');
  const settings = useMemo(()=>worldSettingsOf(doc),[doc?.settings]);
  const scene = useStore(st => st.scene);
  const playing = useStore(st => st.playing);
  useEffect(() => { setOpen('none'); setWt({ tool: 'none', heightLayer:'', layer: 0, foliageType: '', erase: false }); }, [scene]);
  const menu = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const el = menu.current;
    if (!el) return;
    const fit = () => {
      el.style.left = '0px';
      const rect = el.getBoundingClientRect();
      // 宽屏靠左停放，让画笔能直接落在视口中心。
      el.style.left = (window.innerWidth>=900 ? 8-rect.left : Math.min(0, window.innerWidth-rect.right-10)) + 'px';
    };
    // 绘制时保留笔刷面板，切换到其他工具或按 Esc 时才退出。
    const close = () => { setOpen('none'); setWt({tool:'none'}); };
    const switchTool = (e: PointerEvent) => {
      const target = e.target as HTMLElement;
      if (target.closest('.toolbar') && !el.parentElement?.contains(target)) close();
    };
    const escape = (e: KeyboardEvent) => {
      if (e.key === 'Escape') { e.stopPropagation(); close(); }
    };
    fit();
    window.addEventListener('resize', fit);
    window.addEventListener('pointerdown', switchTool, true);
    window.addEventListener('keydown', escape, true);
    return () => {
      window.removeEventListener('resize', fit);
      window.removeEventListener('pointerdown', switchTool, true);
      window.removeEventListener('keydown', escape, true);
    };
  }, [open]);
  useEffect(() => {
    if (!settings) return;
    if(s.heightLayer && !settings.heightLayers?.some(l=>l.id===s.heightLayer && !l.owner)) setWt({heightLayer:''});
    if (!settings.layers[s.layer]) setWt({ layer: 0 });
    if (s.foliageType && !settings.foliage.some(f => f.id === s.foliageType)) setWt({ foliageType: '', erase: false });
  }, [settings, s.layer, s.foliageType]);
  if (!settings) return scene && doc && !playing && !is2D() ? <button onClick={() => openTerrainDialog(scene)}>{tx('＋ 添加地形')}</button> : null;
  const toggle = (t: WorldTool) => { const tool = open === t ? "none" : t; setWt({ tool }); setOpen(tool); };
  const slider = (label: string, key: 'radius' | 'strength' | 'falloff' | 'amount' | 'density' | 'slopeMin' | 'slopeMax', min: number, max: number, step: number) => (
    <label className="item slider">{label} <input type="range" min={min} max={max} step={step} value={s[key]} onChange={(e) => setWt({ [key]: Number(e.target.value) } as Partial<WorldToolState>)} /> <span className="mono">{s[key]}</span></label>
  );
  return (
    <div className="group menu-wrap">
      <button className={s.tool === 'terrain' ? 'on' : ''} title={tx('地形笔刷：左键拖动绘制（按住右键仍然是转视角）')} onClick={() => toggle('terrain')}>{tx('地形')}</button>
      <button className={s.tool === 'foliage' ? 'on' : ''} title={tx('植被笔刷')} onClick={() => toggle('foliage')}>{tx('植被')}</button>
      <button className={s.navVisible ? 'on' : ''} title={tx('显示导航网格（烘焙用 navmesh_bake）')} onClick={() => { const v = A.viewport(); if (v) void showNavMesh(v, !s.navVisible); }}>{tx('导航')}</button>
      {open === 'terrain' && s.tool === 'terrain' && <div ref={menu} className="menu world-menu">
        {s.mode!=='paint' && s.mode!=='tint' && <HeightLayers world={settings}/>}
        <div className="menu-note">{tx('每块')} {settings.chunkSize} {tx('米 · 每边')} {settings.heightRes - 1} {tx('格 /')} {settings.heightRes} {tx('顶点 · 每格')} {Number((settings.chunkSize / (settings.heightRes - 1)).toFixed(3))} {tx('米')}</div>
        <div className="item">{(['raise', 'lower', 'smooth', 'flatten', 'paint', 'tint'] as TerrainMode[]).map((m) => <button key={m} className={s.mode === m ? 'on' : ''} onClick={() => setWt({ mode: m })}>{{ raise: tx('抬高'), lower: tx('降低'), smooth: tx('平滑'), flatten: tx('压平'), paint: tx('绘制'), tint: tx('颜色') }[m]}</button>)}</div>
        {slider(tx('大小'), 'radius', 1, 60, 0.5)}
        {(s.mode === 'raise' || s.mode === 'lower') ? slider(tx('幅度(米)'), 'amount', 0.1, 10, 0.1) : slider(tx('强度'), 'strength', 0.05, 1, 0.05)}
        {slider(tx('衰减'), 'falloff', 0, 1, 0.05)}
        {s.mode === 'tint' && <div className="world-assets">
          <label className="world-field">{tx('叠加色')}<ColorInput value={s.color} onCommit={color=>setWt({color})}/></label>
          <button onClick={() => setWt({ color: '#ffffff', strength: 1 })}>{tx('恢复原色笔刷')}</button>
          <small>{tx('颜色与纹理相乘。白色恢复原色，降低强度可柔和叠色。')}</small>
        </div>}
        {s.mode === 'paint' && <div className="paint-layers" role="group" aria-label={tx('绘制材质层')}>
          {settings.layers.map((l,i)=><button key={i} title={l.name} aria-pressed={s.layer===i}
            onClick={()=>setWt({layer:i})}><i style={{backgroundColor:l.color}}/>{i+1} · {l.name}</button>)}
        </div>}
        {s.mode === 'paint' && <>
          {slider(tx('最小坡度(°)'), 'slopeMin', 0, s.slopeMax, 1)}
          {slider(tx('最大坡度(°)'), 'slopeMax', s.slopeMin, 90, 1)}
          <WorldAssets world={settings} paint />
        </>}
      </div>}
      {open === 'foliage' && s.tool === 'foliage' && <div ref={menu} className="menu world-menu">
        <div className="menu-note">{tx('植被笔刷')}</div>
        <label className="item">{tx('类型')} <select value={s.foliageType} onChange={(e) => setWt({ foliageType: e.target.value })}><option value="">{tx('（擦除时为全部）')}</option>{settings.foliage.map((f) => <option key={f.id} value={f.id}>{f.name}（{f.mesh}）</option>)}</select></label>
        {slider(tx('大小'), 'radius', 1, 60, 0.5)}
        <WorldAssets world={settings} paint={false} />
        {slider(tx('密度(株/m²)'), 'density', 0.005, 4, 0.005)}
        <label className="item check"><input type="checkbox" checked={s.erase} onChange={() => setWt({ erase: !s.erase })} /> {tx('擦除')}</label>
      </div>}
    </div>
  );
}

/** 调试和自动化测试用 */
export const worldDebug = {
  stats: () => { const v = A.viewport(); return v ? { edit: v.view.world?.stats() ?? null, play: v.play?.view.world?.stats() ?? null } : null; },
  heightAt: (x: number, z: number) => A.viewport()?.view.world?.field.heightAt(x, z) ?? null,
  findPath: (from: Vec3, to: Vec3) => getNavigationBackend()?.findPath(from, to) ?? null,
  nav: () => getNavigationBackend()?.stats() ?? null,
  /** 让实体作为导航代理走到 to（运行中） */
  agentMoveTo: (id: string, to: Vec3) => { const b = getNavigationBackend(); if (!b) return false; return b.addAgent(id, { speed: 4 }) && b.setAgentTarget(id, to); },
  agent: (id: string) => getNavigationBackend()?.agentState(id) ?? null,
  setTool: (p: Partial<WorldToolState>) => setWt(p),
  /** 档位的植被密度倍率（T0 0.3） */
  setDensity: (k: number) => setFoliageDensityScale(k),
  /** 渲染统计：draw call、三角形、几何体和贴图数 */
  renderInfo: () => { const r = A.viewport()?.renderer as unknown as { info?: { render?: { calls?: number; drawCalls?: number; triangles?: number }; memory?: { geometries?: number; textures?: number } } } | undefined; const i = r?.info; const v = A.viewport(); const sc = v?.play ? v.play.view.scene : v?.view.scene; let meshes = 0, instanced = 0; sc?.traverseVisible((o) => { const m = o as THREE.Mesh & { isInstancedMesh?: boolean }; if (m.isMesh) { if (m.isInstancedMesh) instanced++; else meshes++; } }); return i ? { visibleMeshes: meshes, visibleInstanced: instanced, geometries: i.memory?.geometries ?? 0, textures: i.memory?.textures ?? 0 } : null; },
  /** 编辑器相机移到 pos 看向 target（性能测试的相机路径用） */
  setCamera: (pos: Vec3, target: Vec3) => { const v = A.viewport(); v?.cam.set(new THREE.Vector3(...pos), new THREE.Vector3(...target)); },
};
